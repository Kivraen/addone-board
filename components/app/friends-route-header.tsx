import { View } from "react-native";
import {StudioHeader,StudioBack} from "./studio-controls";
export function FriendsRouteHeader({title,onBack,disabled}:{title:string;onBack:()=>void;disabled?:boolean}){
 return <View style={{marginBottom:12}}><StudioHeader title={title} left={<StudioBack disabled={disabled} onPress={onBack}/>}/></View>
}
